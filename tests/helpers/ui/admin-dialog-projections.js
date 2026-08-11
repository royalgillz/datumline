// Evaluation read projections, the App harness and DOM readers for the client
// tests of the Reopen, Correct encounter date and time and Correct Care
// Navigator dialogs (build slice 10, sub-slice 10b, area B10), built on
// tests/helpers/ui/evaluation-projections.js.
//
//   entry(action, requires, minLength)  one `allowedActions` entry in the
//                              server's shape `{ action, requires, minLength }`.
//   adminEntries(o)            an Administrator's entries for the three
//                              actions in Header order (`correctEncounter`,
//                              `correctCareNavigator`, `adminReopen`), each
//                              with `requires.reason` true (EVAL: reason on
//                              all three); `reopen: false` leaves Reopen out,
//                              `reopenRequires` sets its other requirements.
//   FORMER_QAS                 the inactive former QAS of DIRECTORY.
//   CARE_NAVIGATORS            MDATA Care Navigator records: `current` (the
//                              fixtures' CN_ID, HAVEN), `second` (active,
//                              HAVEN), `former` (inactive, HAVEN) and `north`
//                              (active, NORTH only).
//   BREACH_CATEGORIES          the bootstrap's breach categories: HAVEN's
//                              three active ones, an inactive HAVEN one and a
//                              foreign one (sla-close-fixtures CATEGORY).
//   closedForAdmin(o)          closed, not escalated, counted; the
//                              Administrator's read offers the three actions
//                              (Reopen from `closed` needs no breach).
//   submittedForAdmin(o)       submitted, awaiting QA Lead review; the two
//                              corrections only (Reopen is not allowed from
//                              `submitted`).
//   coachingOpenForAdmin(o)    assigned_ops with the Ops Coaching attempt
//                              owned by the Operational Personnel user, due
//                              at `deadlineIso` (default an hour before
//                              START_ISO, so overdue: `requires.breach` true
//                              on Reopen, which withdraws it).
//   closedWithFormerQas(o)     closedForAdmin assigned to FORMER_QAS (who
//                              also owned the QAS Submission attempt), so a
//                              reopening to QAS Rework needs a next owner;
//                              `nextStageOwner` sets the Reopen entry's
//                              `requires.nextStageOwner`.
//   afterReopen(r, o)          `r` as the 2xx `data` of a reopening to
//                              `destination`: version + 1, an
//                              `admin_reopened` version, the reopening entry
//                              with REOPEN_REASON, the opened attempt, the
//                              rework entry for QAS Rework, and the timeline
//                              built by EVAL's buildEvaluationTimeline.
//   afterEncounterCorrection(r, o), afterCareNavigatorCorrection(r, cn)
//                              `r` as the 2xx `data` of a correction.
//   COPY                       the dialog and toast wording (G245, G246, the
//                              SLA design's UI States).
//   openAdminPage(o)           renders the real App signed in as `role`
//                              (default the Administrator) at the record's
//                              page under fake timers at START_ISO, the
//                              record reads answering from `server.records`,
//                              each action from `server.actionQueues[name]`
//                              (then hanging), the live stream opened.
//   commitRecord(record)       a responder of the open page's server that
//                              stores `record` and answers 200 with it.
//   closeAdminPage()           undoes openAdminPage's globals.
//   DOM readers                dialogWithButton, openMoreAction,
//                              openReopenDialog, openEncounterDialog,
//                              openCareNavigatorDialog, reasonField,
//                              typeReason, chooseDestination, comboboxes,
//                              optionLabels, pickOption, toastTexts,
//                              preservedBlocks, preservedBlockWith,
//                              isDisabled, bodyHas.
//
// Shapes follow docs/intent/evaluation-workflow/evaluation-workflow-design.md
// (the transition table rows of `adminReopen`, `correctEncounter` and
// `correctCareNavigator`; `requires.reason` for all three; Corrections and
// Administrator Reopening), docs/intent/sla/sla-design.md (breach categories,
// eligibleOwnersFor) and docs/research/slice10/decisions-10.md (G244 to
// G247).
//
// Final location: tests/helpers/ui/admin-dialog-projections.js (the 10b
// pre-flight moves it there; imports below are relative to that location).
//
// Test data only: every name, MRN and ID is fictional.

import { act, cleanup, screen, within } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { vi } from 'vitest';

import { buildEvaluationTimeline } from '../../../src/domain/timeline.js';
import { STAGE_LABELS } from '../../../src/ui/labels.js';
import { createFakeApi, hang, reply, replyError, START_ISO, STORE_EPOCH, useBootClock } from '../server/boot-fake-api.js';
import { buildVersion } from '../server/eval-domain-fixtures.js';
import { renderApp, resetAppGlobals, scriptSignedInFlow, settle } from '../server/signin-app-harness.js';
import { CATEGORY, PROGRAM_SLA_CONFIG } from '../server/sla-close-fixtures.js';
import {
  activeAttemptOf,
  careNavigatorRecord,
  closedRecord,
  DIRECTORY,
  EVAL_ID,
  MY_WORK_PATH,
  pageHeader,
  PEOPLE,
  reopenedRecord,
  reopenedToRework,
  squash,
  storedAttempt,
  submittedForReview,
  TEXT,
  withOperations,
} from './evaluation-projections.js';
import {
  changeEvent,
  createFakeEventSources,
  eventSourceTarget,
  heartbeatEvent,
  installLiveGlobals,
  scriptLiveRoutes,
} from './fake-event-source.js';
import { authMeFor, bootstrapWithDirectory, DIRECTORY_USERS, ulidId } from './work-item-fixtures.js';

export { DIRECTORY, EVAL_ID, PEOPLE, START_ISO, TEXT };

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const T0 = Date.parse(START_ISO);
const iso = (ms) => new Date(ms).toISOString();

export const REOPEN_REASON = TEXT.reopenReason;
export const CORRECTION_REASON = TEXT.encounterCorrectionReason;

export const COPY = Object.freeze({
  reopenButton: (id = EVAL_ID) => `Reopen ${id}`,
  reopenedToast: (id, destination) => `${id} reopened to ${STAGE_LABELS[destination]}`,
  encounterToast: (id) => `${id} encounter corrected`,
  careNavigatorToast: (id, name) => `${id} Care Navigator corrected to ${name}`,
  countsNow: 'Counts immediately as the new version (administrator reopening)',
  notCounted: 'Not counted until resubmitted and validated again',
  coachingWithdrawn: 'Coaching withdrawn',
  slaUnchanged: 'SLA start and deadlines do not change.',
  breachLead: 'Document why this stage passed its deadline.',
  explanationHint: 'What happened on this evaluation to delay this stage.',
  otherReasonHint: 'Name the cause the category list does not cover.',
  nowOverdue: 'This stage is now overdue. Breach documentation is required.',
});

// ---------------------------------------------------------------------------
// allowedActions

const BLANK_REQUIRES = Object.freeze({
  reason: false,
  comment: false,
  instructions: false,
  breach: false,
  duplicateAcknowledgement: false,
  nextStageOwner: false,
  returnReasonCodes: false,
});

export function entry(action, requires = {}, minLength = null) {
  return { action, requires: { ...BLANK_REQUIRES, ...requires }, minLength };
}

export function adminEntries({ reopen = true, corrections = true, reopenRequires = {} } = {}) {
  return [
    ...(corrections ? [entry('correctEncounter', { reason: true }), entry('correctCareNavigator', { reason: true })] : []),
    ...(reopen ? [entry('adminReopen', { reason: true, ...reopenRequires })] : []),
  ];
}

// ---------------------------------------------------------------------------
// Directory, Care Navigators, breach categories

export const FORMER_QAS = DIRECTORY_USERS.inactiveQas;

function navigator(n, name, { status = 'active', programCodes = ['HAVEN'] } = {}) {
  return Object.freeze({ ...careNavigatorRecord(name), id: ulidId('CN', n), status, programCodes });
}

export const CARE_NAVIGATORS = Object.freeze({
  current: Object.freeze(careNavigatorRecord()),
  second: navigator(2, 'Test Navigator Two'),
  former: navigator(3, 'Test Navigator Former', { status: 'inactive' }),
  north: navigator(4, 'Test Navigator North', { programCodes: ['NORTH'] }),
});

export const BREACH_CATEGORIES = Object.freeze([CATEGORY.other, CATEGORY.systemIssueInactive, CATEGORY.foreignWorkload, CATEGORY.awaitingInformation, CATEGORY.workload]);

// ---------------------------------------------------------------------------
// Records

export function closedForAdmin({ allowedActions = adminEntries(), ...overrides } = {}) {
  return closedRecord({ allowedActions, ...overrides });
}

export function submittedForAdmin({ allowedActions = adminEntries({ reopen: false }), ...overrides } = {}) {
  return submittedForReview({ allowedActions, ...overrides });
}

export function coachingOpenForAdmin({ deadlineIso = iso(T0 - HOUR), allowedActions, ...overrides } = {}) {
  const deadline = Date.parse(deadlineIso);
  const coaching = storedAttempt({
    n: 3,
    stageType: 'ops_coaching',
    owner: PEOPLE.ops_personnel,
    startedAtIso: iso(deadline - 9 * HOUR),
    dueSoonAtIso: iso(deadline - 30 * MINUTE),
    deadlineIso,
    followUpAtIso: iso(deadline + 24 * HOUR),
  });
  const base = withOperations();
  return withOperations({
    slaAttempts: [...base.slaAttempts.slice(0, -1), coaching],
    activeAttempt: activeAttemptOf(coaching),
    allowedActions: allowedActions ?? adminEntries({ reopenRequires: { breach: deadline < T0 } }),
    ...overrides,
  });
}

export function closedWithFormerQas({ nextStageOwner = true, ...overrides } = {}) {
  const record = closedForAdmin({ assignedQasUserId: FORMER_QAS.id, allowedActions: adminEntries({ reopenRequires: { nextStageOwner } }), ...overrides });
  // SLA's default QAS owner is the latest QAS-stage attempt's owner (Owner model), so that attempt was the former QAS's too.
  const formerOwner = (entry) => ({ ...entry, ownerUserId: FORMER_QAS.id, ownerNameSnapshot: FORMER_QAS.name });
  const slaAttempts = record.slaAttempts.map((a) => (a.stageType === 'qas_submission' ? { ...a, ownershipHistory: a.ownershipHistory.map(formerOwner) } : a));
  return { ...record, slaAttempts };
}

/** A new version on `record`: the latest content with `content`, made by the Administrator at START_ISO. */
function addVersion(record, reasonKey, content) {
  const n = record.versions.length + 1;
  const latest = record.versions.at(-1);
  const version = buildVersion(n, {
    ...latest,
    id: ulidId('VER', 50 + n),
    versionNumber: n,
    reasonKey,
    content,
    createdAtIso: START_ISO,
    createdByUserId: PEOPLE.administrator.id,
    createdByRole: 'administrator',
  });
  return { ...record, content, versions: [...record.versions, version], currentVersionNumber: n };
}

const withTimeline = (record) => ({ ...record, timeline: buildEvaluationTimeline(record, []) });

export function afterReopen(record, { destination = 'qa_lead_review', owner = PEOPLE.qas, allowedActions = adminEntries({ reopen: false }) } = {}) {
  const base = destination === 'qas_rework' ? reopenedToRework({ assignedQasUserId: owner.id }) : reopenedRecord();
  const versions = base.versions.map((v, i) => (i === base.versions.length - 1 ? { ...v, reasonKey: 'admin_reopened', createdByUserId: PEOPLE.administrator.id, createdByRole: 'administrator' } : v));
  const administrativeReopenings = base.administrativeReopenings.map((r) => ({ ...r, reason: REOPEN_REASON, reopenedAtIso: START_ISO }));
  return withTimeline({
    ...base,
    id: record.id,
    version: record.version + 1,
    versions,
    administrativeReopenings,
    updatedAtIso: START_ISO,
    updatedByUserId: PEOPLE.administrator.id,
    allowedActions,
  });
}

export function afterEncounterCorrection(record, { encounterLocal, encounterAtIso, reason = CORRECTION_REASON, hours = null } = {}) {
  const content = { ...record.content, encounterLocal, encounterAtIso };
  const versioned = addVersion(record, 'encounter_corrected', content);
  return withTimeline({
    ...versioned,
    version: record.version + 1,
    updatedAtIso: START_ISO,
    updatedByUserId: PEOPLE.administrator.id,
    encounterCorrectionHistory: [
      ...record.encounterCorrectionHistory,
      {
        id: ulidId('HIS', 70),
        priorLocal: record.content.encounterLocal,
        correctedLocal: encounterLocal,
        reason,
        actorUserId: PEOPLE.administrator.id,
        actorRole: 'administrator',
        correctedAtIso: START_ISO,
        workflowContext: 'correction',
        relatedVersionNumber: versioned.currentVersionNumber,
        priorTimeToSubmitBusinessHours: record.timeToSubmitBusinessHours ?? null,
        recalculatedTimeToSubmitBusinessHours: hours,
      },
    ],
  });
}

export function afterCareNavigatorCorrection(record, careNavigator, { reason = CORRECTION_REASON } = {}) {
  const content = { ...record.content, careNavigatorId: careNavigator.id, careNavigatorNameSnapshot: careNavigator.name };
  const versioned = addVersion(record, 'care_navigator_corrected', content);
  return withTimeline({
    ...versioned,
    version: record.version + 1,
    updatedAtIso: START_ISO,
    updatedByUserId: PEOPLE.administrator.id,
    careNavigatorCorrectionHistory: [
      ...record.careNavigatorCorrectionHistory,
      {
        id: ulidId('HIS', 71),
        fromCareNavigatorId: record.content.careNavigatorId,
        fromNameSnapshot: record.content.careNavigatorNameSnapshot,
        toCareNavigatorId: careNavigator.id,
        toNameSnapshot: careNavigator.name,
        reason,
        actorUserId: PEOPLE.administrator.id,
        actorRole: 'administrator',
        workflowContext: 'correction',
        atIso: START_ISO,
        relatedVersionNumber: versioned.currentVersionNumber,
      },
    ],
  });
}

// ---------------------------------------------------------------------------
// The App at #/evaluations/{id}

let current = null;

/**
 * Render the App signed in as `role` under fake timers at START_ISO.
 *   records         projections answered by GET /api/evaluations/:id (an ID
 *                   with no record answers 404 NOT_FOUND);
 *   actions         { [actionName]: responder[] } taken in order by POST
 *                   /api/evaluations/:id/actions/<actionName> (a responder
 *                   may be a function of the request); afterwards the
 *                   action hangs;
 *   careNavigators  the bootstrap's MDATA Care Navigators (default all of
 *                   CARE_NAVIGATORS);
 *   directory       the bootstrap's user directory (default DIRECTORY).
 */
export async function openAdminPage({ role = 'administrator', records = [], actions = {}, careNavigators = Object.values(CARE_NAVIGATORS), directory = DIRECTORY, hash } = {}) {
  useBootClock();
  const authMe = authMeFor(role);
  const server = {
    records: new Map(records.map((r) => [r.id, r])),
    storeRev: 42,
    actionQueues: Object.fromEntries(Object.entries(actions).map(([name, list]) => [name, [].concat(list)])),
  };
  const meta = () => ({ storeEpoch: STORE_EPOCH, storeRev: server.storeRev });

  function route(request) {
    const read = /^\/api\/evaluations\/([^/]+)$/.exec(request.path);
    if (request.method === 'GET' && read) {
      const record = server.records.get(decodeURIComponent(read[1]));
      return record ? reply(200, { data: record, meta: meta() }) : replyError(404, 'NOT_FOUND', 'Evaluation not found.');
    }
    const action = /^\/api\/evaluations\/([^/]+)\/actions\/([^/]+)$/.exec(request.path);
    if (request.method === 'POST' && action) {
      const queue = server.actionQueues[action[2]];
      if (queue && queue.length > 0) {
        const next = queue.shift();
        return typeof next === 'function' ? next(request) : next;
      }
    }
    const cn = /^\/api\/care-navigators\/([^/]+)$/.exec(request.path);
    if (request.method === 'GET' && cn) {
      const record = careNavigators.find((c) => c.id === decodeURIComponent(cn[1]));
      return record ? reply(200, { data: record, meta: meta() }) : replyError(404, 'NOT_FOUND', 'Care Navigator not found.');
    }
    return hang();
  }

  const bootstrap = bootstrapWithDirectory(authMe, directory);
  bootstrap.data.careNavigators = careNavigators.map((c) => ({ ...c }));
  bootstrap.data.breachCategories = BREACH_CATEGORIES.map((c) => ({ ...c }));
  const fake = scriptSignedInFlow(createFakeApi({ unmatched: route }), { authMe, bootstrap: reply(200, bootstrap) });
  const emptyList = () => reply(200, { data: [], meta: { ...meta(), nextCursor: null } });
  fake.on('GET', '/api/evaluations', emptyList);
  fake.on('GET', '/api/notifications', emptyList);
  fake.on('GET', '/api/users', emptyList);
  fake.on('GET', '/api/program-sla-configs', () => reply(200, { data: [{ ...PROGRAM_SLA_CONFIG, programCode: 'HAVEN' }], meta: { ...meta(), nextCursor: null } }));
  fake.on('POST', MY_WORK_PATH, () => reply(200, { data: { items: [] }, meta: { ...meta(), nextChangeAtIso: null } }));
  fake.on(
    'POST',
    '/api/notifications/queries/summary',
    () => reply(200, { data: { recipientUserId: authMe.data.user.id, unreadCount: 0, unreadActionCount: 0, latest: [] }, meta: meta() }),
  );
  fake.on('POST', '/api/auth/login', reply(200, authMe));
  scriptLiveRoutes(fake);

  const live = installLiveGlobals({ sources: createFakeEventSources(), locks: undefined });
  current = { live, server, meta };
  const first = records[0]?.id ?? EVAL_ID;
  const view = await renderApp({ fake, hash: hash ?? `#/evaluations/${first}` });
  await settle(40);

  const source = live.sources.live().find((s) => eventSourceTarget(s).path === '/api/events') ?? null;
  if (source) {
    await act(async () => {
      source.open();
      source.emit('heartbeat', heartbeatEvent(new Date().toISOString()));
    });
    await settle(20);
  }

  async function emitRefs(refs) {
    if (!source) throw new Error('The live stream is not open');
    server.storeRev += 1;
    const { payload, id } = changeEvent(server.storeRev, refs);
    await act(async () => {
      source.emit('change', payload, { id });
    });
    await settle(40);
  }

  // Testing Library's async wrapper advances fake timers only through a `jest` global.
  vi.stubGlobal('jest', { advanceTimersByTime: (ms) => vi.advanceTimersByTime(ms) });
  return {
    view,
    fake,
    server,
    authMe,
    user: userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) }),
    /** Every `name` action sent for `id` so far. */
    sends: (name, id = first) => fake.requestsTo('POST', `/api/evaluations/${id}/actions/${name}`),
    /** Store `record` and send its `updated` change ref. */
    async replaceRecord(record) {
      server.records.set(record.id, record);
      await emitRefs([{ collection: 'evaluations', id: record.id, version: record.version, op: 'updated' }]);
    },
    /** The reader lost visibility of `id`: the read answers 404 and a `revoked` ref arrives. */
    async revoke(id = first) {
      server.records.delete(id);
      await emitRefs([{ collection: 'evaluations', id, op: 'revoked' }]);
    },
    async navigateTo(target) {
      const oldURL = window.location.href;
      await act(async () => {
        window.history.pushState(null, '', `${window.location.pathname}${window.location.search}${target}`);
        window.dispatchEvent(new HashChangeEvent('hashchange', { oldURL, newURL: window.location.href }));
      });
      await settle(40);
    },
  };
}

/** A responder of the open page's server: store `record` as the current version and answer 200 with it. */
export function commitRecord(record) {
  return () => {
    const { server, meta } = current;
    server.records.set(record.id, record);
    server.storeRev += 1;
    return reply(200, { data: record, meta: meta() });
  };
}

export function closeAdminPage() {
  cleanup();
  current?.live.restore();
  current = null;
  resetAppGlobals();
  vi.useRealTimers();
}

// ---------------------------------------------------------------------------
// Reading and acting on the dialogs

export function isDisabled(element) {
  return Boolean(element?.disabled) || element?.getAttribute('aria-disabled') === 'true';
}

export function bodyHas(text) {
  return squash(document.body.textContent).includes(squash(text));
}

/** The innermost open dialog (dialog or alertdialog) holding a button named exactly `name`, or null. */
export function dialogWithButton(name) {
  const all = [...document.querySelectorAll('[role="dialog"], [role="alertdialog"]')].filter((d) =>
    [...d.querySelectorAll('button')].some((b) => (b.textContent ?? '').replace(/\s+/g, ' ').trim() === name),
  );
  return all.find((d) => !all.some((other) => other !== d && d.contains(other))) ?? null;
}

/** Choose `label` from the evaluation page header's More actions menu. */
export async function openMoreAction(user, label) {
  const trigger = within(pageHeader()).getByRole('button', { name: 'More actions' });
  trigger.focus();
  await user.keyboard('{Enter}');
  await settle(20);
  await user.click(within(screen.getByRole('menu')).getByRole('menuitem', { name: label }));
  await settle(20);
}

export async function openReopenDialog(user, id = EVAL_ID) {
  await openMoreAction(user, 'Reopen');
  const dialog = dialogWithButton(COPY.reopenButton(id));
  if (!dialog) throw new Error('No Reopen dialog');
  return dialog;
}

export async function openEncounterDialog(user) {
  await openMoreAction(user, 'Correct encounter date and time');
  const dialog = dialogWithButton('Correct encounter date and time');
  if (!dialog) throw new Error('No Correct encounter date and time dialog');
  return dialog;
}

export async function openCareNavigatorDialog(user) {
  await openMoreAction(user, 'Correct Care Navigator');
  const dialog = dialogWithButton('Correct Care Navigator');
  if (!dialog) throw new Error('No Correct Care Navigator dialog');
  return dialog;
}

export function reasonField(dialog) {
  return within(dialog).getByRole('textbox', { name: /reason/i, hidden: true });
}

export async function typeReason(user, dialog, text = REOPEN_REASON) {
  await user.click(reasonField(dialog));
  await user.paste(text);
  await settle(10);
}

export async function chooseDestination(user, dialog, destination) {
  await user.click(within(dialog).getByRole('radio', { name: STAGE_LABELS[destination] }));
  await settle(20);
}

/** The comboboxes of `dialog` other than the breach category. */
export function comboboxes(dialog) {
  return within(dialog)
    .queryAllByRole('combobox', { hidden: true })
    .filter((c) => !/Breach category/i.test(c.getAttribute('aria-label') ?? '') && !/Breach category/i.test(labelText(c)));
}

function labelText(control) {
  const ids = (control.getAttribute('aria-labelledby') ?? '').split(/\s+/).filter(Boolean);
  return ids.map((id) => document.getElementById(id)?.textContent ?? '').join(' ');
}

/** Open `combobox` and return its option labels in order, closing it again. */
export async function optionLabels(user, combobox) {
  await user.click(combobox);
  await settle(10);
  const labels = screen.queryAllByRole('option').map((o) => (o.textContent ?? '').replace(/\s+/g, ' ').trim());
  await user.keyboard('{Escape}');
  await settle(10);
  return labels;
}

export async function pickOption(user, combobox, name) {
  await user.click(combobox);
  await settle(10);
  await user.click(within(document.body).getByRole('option', { name }));
  await settle(20);
}

/** The toasts of a toast region ('status' polite, 'alert' assertive), as squashed text. */
export function toastTexts(role = 'status') {
  return [...document.querySelectorAll(`[role="${role}"]`)]
    .flatMap((region) => [...region.children])
    .filter((el) => el.querySelector('button[aria-label="Dismiss notification"]'))
    .map((el) => squash(el.textContent));
}

/** The PreservedText blocks on screen: each "Copy text" button's block, which also holds "Dismiss". */
export function preservedBlocks() {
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

export function preservedBlockWith(text) {
  return preservedBlocks().find((block) => (block.textContent ?? '').includes(text)) ?? null;
}
